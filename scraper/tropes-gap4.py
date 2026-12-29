#!/usr/bin/env python3
"""
tropes-gap4.py — duo/trio folder splitting for the trope gap.

TVTropes groups recurring sidekicks and henchmen into combined folders
("Mugsy and Rhino", "Snap and Numbers", "Hawk & Dove", "Jor-El and Lara").
The earlier passes never split those labels, so each member stayed trope-less.

Strict rules (the and-split is noisy, so everything else is locked down):
  - vault-universe pages only (PAGE_SHOWS match, non-vault excluded)
  - folder label split on / , 'and' & — parts >= 4 chars
  - EXACT normalized equality only (no fuzzy, no containment)
  - honorific-canonical exact match too (reuses gap3 logic)
  - reject: structural/'General' labels, labels > 60 chars, labels
    containing 'open/close' (nested-folder concatenation garbage)
  - reject vault "group characters" (X's Henchmen, ...'s Gang, Crew,
    Officers, Ops, Followers) — they must not inherit the boss's folder
  - a folder may assign at most 3 characters (duo/trio), never more

Run:  python3 scraper/tropes-gap4.py   (offline — cache only)
Log:  scraper/logs/tropes-gap4.log
"""
import importlib.util
import json
import os
import re
import sqlite3
import time
from pathlib import Path

ROOT = Path('/home/z/my-project')
OUT = ROOT / 'scraper' / 'data' / 'tropes.json'
LOG = ROOT / 'scraper' / 'logs' / 'tropes-gap4.log'

spec = importlib.util.spec_from_file_location('tg', ROOT / 'scraper' / 'tropes-gap.py')
tg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tg)

spec3 = importlib.util.spec_from_file_location('tg3', ROOT / 'scraper' / 'tropes-gap3.py')
tg3 = importlib.util.module_from_spec(spec3)
spec3.loader.exec_module(tg3)

PAGE_EXCLUDE = re.compile(
    r'(GodsAndMonsters|2016|2019|1997|AmazingFriends|JusticeLeagueAction|'
    r'TheBatmanSaga|TheBatman2022|Joker2019|BlueBeetle|CatwomanSelinaKyle|'
    r'BeastsOfNoNation|Barbie|RoseAndThorn|BatmanCharacter|NewAnimatedSeries|'
    r'JusticeLeagueOfAmerica)', re.I)

GROUP_CHAR = re.compile(
    r"(henchmen|henchman|followers|'s gang|gang\b|crew\b|guards?\b|officers?|"
    r"ops\b|commandos?|troopers|technicians|scientists|duplicant|anchor\b|"
    r"correspondent|newscaster|announcer|reporter)", re.I)


def log(msg):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {msg}\n")
    print(f"[gap4 {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def split_parts(label):
    """Split a duo/trio folder label into member-name candidates."""
    label = tg.clean(label)
    parts = set()
    for chunk in re.split(r'[/,]| \band\b | & ', label):
        chunk = chunk.strip(' ,.')
        if len(tg.norm(chunk)) >= 4:
            parts.add(chunk)
    for paren in re.findall(r'\(([^)]{3,120})\)', label):
        if tg.META_PAREN.search(paren) or re.match(r'female|male', paren, re.I):
            continue
        for chunk in re.split(r'[,]| \band\b ', paren):
            chunk = chunk.strip(' ,.')
            if len(tg.norm(chunk)) >= 4:
                parts.add(chunk)
    return parts


def main():
    vault = tg.load_vault()
    db = sqlite3.connect(str(ROOT / 'db' / 'custom.db'))
    tropes = json.load(open(OUT))
    have = {k for k in tropes if k in vault and not k.startswith('bcc-')}
    need = [s for s in vault if s not in have]
    # group/role characters never inherit a boss folder
    need = [s for s in need if not GROUP_CHAR.search(vault[s]['parts'][0] if vault[s]['parts'] else '')]
    log(f"eligible remainder (non-group): {len(need)}")

    folders = []
    for p in sorted((ROOT / 'scraper' / 'raw' / 'tvtropes').glob('*.html')):
        if p.stat().st_size < 15000:
            continue
        text = p.read_text(encoding='utf-8', errors='ignore')
        if '<!--404-->' in text[:200]:
            continue
        if PAGE_EXCLUDE.search(p.stem):
            continue
        if not (tg.page_shows(p.stem.replace('_', '')) or tg.page_shows(p.stem)):
            continue
        for f in tg.parse_page(p.stem, text):
            label = f['label']
            if (tg.STRUCTURAL.match(label) or tg3.STRUCT_EXTRA.match(label)
                    or len(label) > 60 or 'open/close' in label.lower()):
                continue
            f['parts'] = split_parts(label)
            folders.append(f)
    log(f"vault-universe folders with clean labels: {len(folders)}")

    found = {}
    for f in folders:
        assigned = 0
        for part in f['parts']:
            pn = tg.norm(part)
            hp = tg3.honornorm(part)
            for slug in need:
                if slug in found or assigned >= 3:
                    continue
                names = vault[slug]['names']
                if pn in names or hp in {tg3.honornorm(n) for n in
                                         [p2 for p2 in vault[slug]['parts']]}:
                    found[slug] = {'name': f['label'],
                                   'source': 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/' + f['page'],
                                   'tropes': f['tropes']}
                    assigned += 1
                    log(f"  {vault[slug]['parts'][0]!r} <- part '{part}' of '{f['label']}' @ {f['page']} ({len(f['tropes'])} tropes)")

    log(f"gap4 recovered: {len(found)}")
    for slug, entry in found.items():
        if slug not in tropes or not tropes[slug].get('tropes'):
            tropes[slug] = entry
    if found:
        backup = str(OUT) + '.bak-gap4'
        os.replace(OUT, backup)
        with open(OUT, 'w') as f:
            json.dump(tropes, f, indent=1)
    db_attached = sum(1 for k in tropes if k in vault)
    log(f"tropes.json: {db_attached} DB-attached entries")

    if found:
        try:
            import urllib.request
            req = urllib.request.Request('http://localhost:3000/api/admin/pipeline',
                                         method='POST', data=b'{"job":"sync"}',
                                         headers={'Content-Type': 'application/json'})
            with urllib.request.urlopen(req, timeout=90) as r:
                log(f"sync POST -> HTTP {r.status}")
        except Exception as e:
            log(f"sync POST failed: {e}")
    log('[tropes-gap4] DONE')


if __name__ == '__main__':
    main()
