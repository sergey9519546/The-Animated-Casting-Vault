#!/usr/bin/env python3
"""
tropes-gap7.py — FINAL pass: label-prefix fix + denylist purge.

  1. The "open/close all folders" toggle text concatenates into the FIRST
     folder label on some pages (e.g. TheZetaProject's "Infiltration Unit
     Zeta"). Earlier passes rejected such labels outright — this pass strips
     the prefix and matches the clean remainder ("Infiltration Unit Zeta"
     -> vault 'Zeta').
  2. Purges the known-bad attributions identified during audits (wrong-
     universe Static Shock matches, boss-folder->group-character matches).

Run:  python3 scraper/tropes-gap7.py   (offline — cache only)
Log:  scraper/logs/tropes-gap7.log
"""
import importlib.util
import json
import os
import re
import sqlite3
import time
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path('/home/z/my-project')
OUT = ROOT / 'scraper' / 'data' / 'tropes.json'
LOG = ROOT / 'scraper' / 'logs' / 'tropes-gap7.log'

spec = importlib.util.spec_from_file_location('tg', ROOT / 'scraper' / 'tropes-gap.py')
tg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tg)
spec3 = importlib.util.spec_from_file_location('tg3', ROOT / 'scraper' / 'tropes-gap3.py')
tg3 = importlib.util.module_from_spec(spec3)
spec3.loader.exec_module(tg3)

tg.PAGE_SHOWS = list(tg.PAGE_SHOWS) + [
    (r'^TheZetaProject', {'beyond'}),
    (r'^StaticShock', {'btas', 'tnba', 'beyond', 'jl', 'jlu', 'stas'}),
    (r'^GothamGirls', {'btas', 'tnba'}),
]

PAGE_EXCLUDE = re.compile(
    r'(GodsAndMonsters|2016|2019|1997|AmazingFriends|JusticeLeagueAction|'
    r'TheBatmanSaga|TheBatman2022|Joker2019|BlueBeetle|CatwomanSelinaKyle|'
    r'BeastsOfNoNation|Barbie|RoseAndThorn|BatmanCharacter|NewAnimatedSeries|'
    r'JusticeLeagueOfAmerica)', re.I)

GROUP_OR_POSSESSIVE = re.compile(
    r"(henchmen|henchman|followers|'s gang|gang\b|crew\b|guards?\b|officers?|"
    r"ops\b|commandos?|troopers|duplicant|'s\b|correspondent|newscaster)", re.I)

# audited wrong matches — never attach these
DENYLIST = {
    'black-spider',      # BTAS minion "Spider" != Black Spider
    'commander-steel',   # folder "Steel" is John Henry Irons
    'sons-of-batman',    # group != Batman himself
    'iron',              # DC "Iron" != Marvel Iron Spider-Man
    'gold',              # unverifiable "Gold" != Booster Gold
    'chief',             # unverifiable duplicate of Chief Angel Rojas
    'trina',             # Static Shock's Trina Jessup != Beyond's Trina
    'tamara',            # Static Shock's Tamara Lawrence != Beyond's Tamara
    'nick',              # Static Shock's Nick Connor != BTAS's Nick
    'onyx',              # no show data, unverifiable
}

TITLES = {'det', 'detective', 'dr', 'doctor', 'captain', 'general', 'officer',
          'agent', 'professor', 'sgt', 'sergeant', 'chief', 'mayor', 'judge',
          'commissioner', 'mrs', 'mr', 'ms', 'miss', 'sir', 'lord', 'warden',
          'governor', 'president', 'reverend', 'lieutenant', 'colonel'}
COMMON_WORDS = {'general', 'doctor', 'professor', 'captain', 'mother', 'father',
                'sister', 'brother', 'uncle', 'aunt', 'master', 'mistress',
                'judge', 'mayor', 'chief', 'agent', 'officer', 'detective',
                'female', 'male', 'young', 'old', 'boy', 'girl', 'man', 'woman'}


def log(msg):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {msg}\n")
    print(f"[gap7 {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def toks(s):
    return {t for t in re.sub(r'[^a-z0-9 ]', ' ', s.lower()).split()
            if t not in ('the', 'a', 'an')}


def strip_title(name):
    parts = name.split()
    if len(parts) > 1 and re.sub(r'[^a-z]', '', parts[0].lower()) in TITLES:
        return ' '.join(parts[1:])
    return None


def split_parts(label):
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


def clean_label(label):
    """Strip the 'open/close all folders' toggle prefix some pages embed."""
    label = re.sub(r'^open/close all folders\s*', '', label, flags=re.I).strip()
    return label


def main():
    vault = tg.load_vault()
    db = sqlite3.connect(str(ROOT / 'db' / 'custom.db'))
    tropes = json.load(open(OUT))

    # ---- purge denylist
    purged = [s for s in DENYLIST if s in tropes]
    for s in purged:
        del tropes[s]
    log(f"purged denylist entries: {purged}")

    have = {k for k in tropes if k in vault and not k.startswith('bcc-')}
    need = [s for s in vault if s not in have and s not in DENYLIST]
    need = [s for s in need
            if not GROUP_OR_POSSESSIVE.search(vault[s]['parts'][0] if vault[s]['parts'] else '')]
    log(f"eligible remainder: {len(need)}")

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
            label = clean_label(f['label'])
            if not label or tg.STRUCTURAL.match(label) or tg3.STRUCT_EXTRA.match(label) or len(label) > 60:
                continue
            f['label'] = label
            f['parts'] = split_parts(label)
            folders.append(f)
    log(f"universe folders: {len(folders)}")

    found = {}
    for f in folders:
        fs = tg.page_shows(f['page'])
        for part in f['parts']:
            pt = toks(part)
            pn = tg.norm(part)
            for slug in need:
                if slug in found:
                    continue
                vshows = vault[slug]['shows']
                if vshows and not (vshows & fs):
                    continue
                for vp in vault[slug]['parts']:
                    vt = toks(vp)
                    vn = tg.norm(vp)
                    st = strip_title(vp)
                    if (pn in vault[slug]['names']
                            or (st and tg.norm(st) == pn)
                            or (vt and vt <= pt and len(vn) >= 4)
                            or (len(pt) == 1 and len(pn) >= 5 and pt <= vt
                                and pn not in COMMON_WORDS)
                            or (len(pn) >= 10 and len(vn) >= 10
                                and SequenceMatcher(None, pn, vn).ratio() >= 0.95)):
                        found[slug] = {'name': f['label'],
                                       'source': 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/' + f['page'],
                                       'tropes': f['tropes']}
                        log(f"  {vault[slug]['parts'][0]!r} <- '{part}' @ {f['page']} ({len(f['tropes'])} tropes)")
                        break

    log(f"gap7 recovered: {len(found)}")
    for slug, entry in found.items():
        if slug not in tropes or not tropes[slug].get('tropes'):
            tropes[slug] = entry
    backup = str(OUT) + '.bak-gap7'
    os.replace(OUT, backup)
    with open(OUT, 'w') as f:
        json.dump(tropes, f, indent=1)
    db_attached = sum(1 for k in tropes if k in vault)
    log(f"tropes.json: {db_attached} DB-attached entries")

    try:
        import urllib.request
        req = urllib.request.Request('http://localhost:3000/api/admin/pipeline',
                                     method='POST', data=b'{"job":"sync"}',
                                     headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=90) as r:
            log(f"sync POST -> HTTP {r.status}")
    except Exception as e:
        log(f"sync POST failed: {e}")
    log('[tropes-gap7] DONE')


if __name__ == '__main__':
    main()
