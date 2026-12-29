#!/usr/bin/env python3
"""
tropes-gap3.py — honorific-canonicalization squeeze for the trope gap.

Catches characters whose vault name and TVTropes folder label differ only
by an honorific ("Dr. Fate" vs "Doctor Fate", "Mr. Stern" vs "Stern").
The earlier passes norm() both to different keys, so they never matched.

Rules (strict, label-only, vault-universe pages only):
  - canonicalize abbreviations: dr->doctor, mr->mister, prof->professor
  - full-canonical exact equality ("Dr. Fate" == "Doctor Fate")
  - OR asymmetric personal-honorific strip ("Mr. Stern" == "Stern",
    remainder >= 5 chars) — rank honorifics (captain/general/…) are NEVER
    stripped asymmetrically ("Captain Storm" != "Storm")
  - structural labels ('In General', letter ranges) excluded
  - pages from non-vault continuities excluded (GodsAndMonsters, movie
    comics like BatmanBeyond2016, Joker2019, …)

Run:  python3 scraper/tropes-gap3.py   (offline — cache only)
Log:  scraper/logs/tropes-gap3.log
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
LOG = ROOT / 'scraper' / 'logs' / 'tropes-gap3.log'

spec = importlib.util.spec_from_file_location('tg', ROOT / 'scraper' / 'tropes-gap.py')
tg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tg)

HONOR_CANON = {
    'dr': 'doctor', 'mr': 'mister', 'prof': 'professor',
}
PERSONAL_HONOR = {'doctor', 'mister', 'mrs', 'ms', 'miss', 'professor', 'sir'}
RANK_HONOR = {'captain', 'general', 'colonel', 'sergeant', 'lieutenant', 'major', 'chief'}
STRUCT_EXTRA = re.compile(r'^(in general|general|others|misc(ellaneous)?|various)$', re.I)

# non-vault continuities — never attribute from these pages
PAGE_EXCLUDE = re.compile(
    r'(GodsAndMonsters|2016|2019|1997|AmazingFriends|JusticeLeagueAction|'
    r'TheBatmanSaga|TheBatman2022|Joker2019|BlueBeetle|CatwomanSelinaKyle|'
    r'BeastsOfNoNation|Barbie|RoseAndThorn|BatmanCharacter)', re.I)


def log(msg):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {msg}\n")
    print(f"[gap3 {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def tokens(s):
    s = re.sub(r'[^A-Za-z ]', ' ', s.lower())
    return [t for t in s.split() if t and t not in ('the', 'a', 'an')]


def canon_toks(ts):
    return [HONOR_CANON.get(t, t) for t in ts]


def honornorm(s):
    """Canonicalized full normalization."""
    return ''.join(canon_toks(tokens(s)))


def strip_personal(ts):
    if ts and ts[0] in PERSONAL_HONOR:
        return ts[1:]
    return ts


def honor_match(label, name):
    """True if label and name refer to the same person modulo honorifics."""
    lt, nt = tokens(label), tokens(name)
    if not lt or not nt:
        return False
    lc, nc = canon_toks(lt), canon_toks(nt)
    if lc == nc:
        return True
    # rank honorifics present on either side must match exactly
    l_rank = lt[0] in RANK_HONOR
    n_rank = nt[0] in RANK_HONOR
    if l_rank != n_rank:
        return False
    if l_rank and lt[0] != nt[0]:
        return False
    ls, ns = strip_personal(lc), strip_personal(nc)
    if not ls or not ns:
        return False
    if ls == ns and len(''.join(ls)) >= 5:
        return True
    return False


def main():
    vault = tg.load_vault()
    db = sqlite3.connect(str(ROOT / 'db' / 'custom.db'))
    tropes = json.load(open(OUT))
    have = {k for k in tropes if k in vault and not k.startswith('bcc-')}
    need = [s for s in vault if s not in have]
    log(f"remainder before gap3: {len(need)}")

    # parse vault-universe cached pages only
    folders = []
    from pathlib import Path as P
    for p in sorted((ROOT / 'scraper' / 'raw' / 'tvtropes').glob('*.html')):
        if p.stat().st_size < 15000:
            continue
        text = p.read_text(encoding='utf-8', errors='ignore')
        if '<!--404-->' in text[:200]:
            continue
        if PAGE_EXCLUDE.search(p.stem):
            continue
        if not tg.page_shows(p.stem.replace('_', '')) and not tg.page_shows(p.stem):
            continue
        folders.extend(tg.parse_page(p.stem, text))
    log(f"vault-universe folders: {len(folders)}")

    found = {}
    for f in folders:
        label = f['label']
        if STRUCT_EXTRA.match(label) or tg.STRUCTURAL.match(label):
            continue
        for slug in need:
            if slug in found:
                continue
            vp = vault[slug]['parts']
            if not vp:
                continue
            # label vs canonical name parts (label-only, honorific-aware)
            if any(honor_match(label, part) for part in vp):
                found[slug] = {'name': label,
                               'source': 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/' + f['page'],
                               'tropes': f['tropes']}
                log(f"  {vault[slug]['parts'][0]!r} <- folder '{label}' @ {f['page']} ({len(f['tropes'])} tropes)")
                continue
            # rich names too, but ONLY exact single-name equality with
            # honorific awareness (no fuzzy), min length 5
            for nm in f['names']:
                if len(tg.norm(nm)) >= 5 and any(honor_match(nm, part) for part in vp):
                    found[slug] = {'name': label,
                                   'source': 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/' + f['page'],
                                   'tropes': f['tropes']}
                    log(f"  {vault[slug]['parts'][0]!r} <- rich '{nm}' @ {f['page']} ({len(f['tropes'])} tropes)")
                    break

    log(f"gap3 recovered: {len(found)}")

    for slug, entry in found.items():
        if slug not in tropes or not tropes[slug].get('tropes'):
            tropes[slug] = entry
    if found:
        backup = str(OUT) + '.bak-gap3'
        os.replace(OUT, backup)
        with open(OUT, 'w') as f:
            json.dump(tropes, f, indent=1)
    db_attached = sum(1 for k in tropes if k in vault)
    log(f"tropes.json: {db_attached} DB-attached entries; remainder {len(need) - len(found)}")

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
    log('[tropes-gap3] DONE')


if __name__ == '__main__':
    main()
