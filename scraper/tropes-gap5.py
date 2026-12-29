#!/usr/bin/env python3
"""
tropes-gap5.py — final name-variant squeeze for the trope gap.

Catches same-person name variants the earlier exact/fuzzy passes missed:

  A  title-strip: "Det. Renee Montoya" == folder "Renee Montoya"
     (leading title token removed from the vault side, remainder exact)
  B  vault-tokens ⊆ folder-part tokens: "Talia" ⊆ "Talia al Ghul",
     "Detective Bowman" ⊆ "Detective Kurt Bowman"
  C  single folder token ⊆ vault tokens: "Anthony" ⊆ "Anthony Romulus"
     (part >= 5 chars, not a common word; possessive/group vault names
     like "Connor and Geena's Son" rejected)
  D  long-name fuzzy >= 0.95: "Morgaine le Faye" ~ "Morgaine Le Fey"

All rules additionally require the folder's page universe to intersect
the character's show universe. Vault-universe pages only.

Run:  python3 scraper/tropes-gap5.py   (offline — cache only)
Log:  scraper/logs/tropes-gap5.log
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
LOG = ROOT / 'scraper' / 'logs' / 'tropes-gap5.log'

spec = importlib.util.spec_from_file_location('tg', ROOT / 'scraper' / 'tropes-gap.py')
tg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tg)
spec3 = importlib.util.spec_from_file_location('tg3', ROOT / 'scraper' / 'tropes-gap3.py')
tg3 = importlib.util.module_from_spec(spec3)
spec3.loader.exec_module(tg3)

TITLES = {'det', 'detective', 'dr', 'doctor', 'captain', 'general', 'officer',
          'agent', 'professor', 'sgt', 'sergeant', 'chief', 'mayor', 'judge',
          'commissioner', 'mrs', 'mr', 'ms', 'miss', 'sir', 'lord', 'warden',
          'governor', 'president', 'reverend', 'lieutenant', 'colonel'}
COMMON_WORDS = {'general', 'doctor', 'professor', 'captain', 'mother', 'father',
                'sister', 'brother', 'uncle', 'aunt', 'master', 'mistress',
                'judge', 'mayor', 'chief', 'agent', 'officer', 'detective',
                'female', 'male', 'young', 'old', 'boy', 'girl', 'man', 'woman'}

PAGE_EXCLUDE = re.compile(
    r'(GodsAndMonsters|2016|2019|1997|AmazingFriends|JusticeLeagueAction|'
    r'TheBatmanSaga|TheBatman2022|Joker2019|BlueBeetle|CatwomanSelinaKyle|'
    r'BeastsOfNoNation|Barbie|RoseAndThorn|BatmanCharacter|NewAnimatedSeries|'
    r'JusticeLeagueOfAmerica)', re.I)

GROUP_OR_POSSESSIVE = re.compile(
    r"(henchmen|henchman|followers|'s gang|gang\b|crew\b|guards?\b|officers?|"
    r"ops\b|commandos?|troopers|duplicant|'s\b|correspondent|newscaster)", re.I)


def log(msg):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {msg}\n")
    print(f"[gap5 {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def toks(s):
    return {t for t in re.sub(r'[^a-z0-9 ]', ' ', s.lower()).split()
            if t not in ('the', 'a', 'an')}


def strip_title(name):
    parts = name.split()
    if len(parts) > 1 and re.sub(r'[^a-z]', '', parts[0].lower()) in TITLES:
        return ' '.join(parts[1:])
    return None


def main():
    vault = tg.load_vault()
    db = sqlite3.connect(str(ROOT / 'db' / 'custom.db'))
    tropes = json.load(open(OUT))
    have = {k for k in tropes if k in vault and not k.startswith('bcc-')}
    need = [s for s in vault if s not in have]
    need = [s for s in need
            if not GROUP_OR_POSSESSIVE.search(vault[s]['parts'][0] if vault[s]['parts'] else '')]
    log(f"eligible remainder: {len(need)}")

    # parse vault-universe folders, split duo/trio labels into parts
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
            parts = set()
            for chunk in re.split(r'[/,]| \band\b | & ', tg.clean(label)):
                chunk = chunk.strip(' ,.')
                if len(tg.norm(chunk)) >= 4:
                    parts.add(chunk)
            for paren in re.findall(r'\(([^)]{3,120})\)', tg.clean(label)):
                if tg.META_PAREN.search(paren) or re.match(r'female|male', paren, re.I):
                    continue
                for chunk in re.split(r'[,]| \band\b ', paren):
                    chunk = chunk.strip(' ,.')
                    if len(tg.norm(chunk)) >= 4:
                        parts.add(chunk)
            f['parts'] = parts
            folders.append(f)
    log(f"vault-universe folders: {len(folders)}")

    found = {}
    why_map = {}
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
                hit = None
                for vp in vault[slug]['parts']:
                    vt = toks(vp)
                    vn = tg.norm(vp)
                    # A: title-strip exact
                    st = strip_title(vp)
                    if st and tg.norm(st) == pn:
                        hit = 'title-strip'
                        break
                    # B: vault tokens subset of folder tokens
                    if vt and vt <= pt and len(vn) >= 4:
                        hit = 'vault-subset'
                        break
                    # C: single folder token within vault tokens
                    if len(pt) == 1 and len(pn) >= 5 and pt <= vt \
                            and pn not in COMMON_WORDS:
                        hit = 'folder-token'
                        break
                    # D: long-name fuzzy
                    if len(pn) >= 10 and len(vn) >= 10 \
                            and SequenceMatcher(None, pn, vn).ratio() >= 0.95:
                        hit = 'long-fuzzy'
                        break
                if hit:
                    found[slug] = {'name': f['label'],
                                   'source': 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/' + f['page'],
                                   'tropes': f['tropes']}
                    why_map[slug] = hit
                    log(f"  {vault[slug]['parts'][0]!r} <- '{part}' of '{f['label'][:44]}' @ {f['page'][:38]} [{hit}] ({len(f['tropes'])} tropes)")

    log(f"gap5 recovered: {len(found)}")
    for slug, entry in found.items():
        if slug not in tropes or not tropes[slug].get('tropes'):
            tropes[slug] = entry
    if found:
        backup = str(OUT) + '.bak-gap5'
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
    log('[tropes-gap5] DONE')


if __name__ == '__main__':
    main()
