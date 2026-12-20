#!/usr/bin/env python3
"""
tropes-universe-clean.py v2 — purge wrong-universe trope attributions
(2026-11-19 audit).

FINDING: tropes.json carries DB-attached entries sourced from pages
OUTSIDE the vault's universes — Batman: Caped Crusader (2024), The Batman
(2022) movie, Joker (2019), Barbie, Justice League Action (2016), JLA
comics (TitleTeam / Antagonists / Cadre / Crime Syndicate), Justice
League: Crisis on Two Earths, Justice League Dark, Gods and Monsters,
Batman And Robin 1997, Batman Beyond 2016 comic, Spider-Man And His
Amazing Friends, Spider-Man: The New Animated Series (2003), Harley Quinn
comic pages. Flagship vault characters carry ANOTHER continuity's trope
lists (joker, two-face-harvey-dent, dr-leslie-thompkins, summer-gleeson,
zatanna, batman-bruce-wayne, ...).

v2 fixes over the first draft (dry-run review):
  - character shows come from the LIVE DB via the site API (ordered,
    accurate) — load_vault()'s slugify misses leave phantom empty sets
  - source pages normalize: strip "Characters/<Characters_>..." double
    prefixes some entries carry (stems recorded as page names)
  - empty-shows characters (the 182 franchise imports) keep entries from
    mapped-universe pages — unverifiable but not provably wrong

PASS:
  1. Parse every cached TVTropes page; keep folders from pages that map
     to a vault universe (gap7 PAGE_SHOWS + X-Men TAS) and are not
     excluded (gap7 PAGE_EXCLUDE + CrisisOnTwoEarths + JusticeLeagueDark).
  2. Classify every DB-attached entry: ok / bad (see above).
  3. Re-match bad entries from valid folders with a STRICT matcher:
       - manual map hit on the label, or
       - EXACT normalized equality between a rich folder name and a vault
         name part (no fuzzy, no substring — "Barbara Gordon" no longer
         matches "Barbara Gordon's friends")
     plus a HARD show filter (folder page shows ∩ char shows ≠ ∅; skipped
     for empty-shows chars) and a primary-show bonus.
     Contention: a folder awards only its single best slug (strict margin
     over the runner-up, else ambiguous → nobody); each slug keeps its
     best folder. No award → DROP (no tropes beats wrong tropes).
  4. Purge the bcc-* namespace (attaches to no DB slug).
  5. Atomic write + pipeline sync POST (sync clears DB tropes for
     dropped slugs — tropeLookup returns [] when the key is absent).

Usage:
  python3 scraper/tropes-universe-clean.py --dry   # log only, no write
  python3 scraper/tropes-universe-clean.py         # apply + sync
Log: scraper/logs/tropes-universe-clean.log
"""
import importlib.util
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path('/home/z/my-project')
OUT = ROOT / 'scraper' / 'data' / 'tropes.json'
LOG = ROOT / 'scraper' / 'logs' / 'tropes-universe-clean.log'
SHOWS_FILE = Path('/tmp/vault-shows.json')  # slug -> [show, ...] (API dump)

# reuse the gap scraper's parser/matcher (no side effects at import)
spec = importlib.util.spec_from_file_location('tg', ROOT / 'scraper' / 'tropes-gap.py')
tg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tg)

PAGE_SHOWS = [
    (r'^(TheNewBatmanAdventures|BatmanTheAnimatedSeries)', {'btas', 'tnba'}),
    (r'^BatmanBeyond', {'beyond'}),
    (r'^SupermanTheAnimatedSeries', {'stas'}),
    (r'^SpiderManTheAnimatedSeries', {'spiderman'}),
    (r'^XMenTheAnimatedSeries', {'spiderman'}),
    (r'^JusticeLeagueUnlimited', {'jlu'}),
    (r'^JusticeLeague', {'jl', 'jlu'}),
    (r'^TheBatman2004|^TheBatman(?!2022)', {'batman2004'}),
    (r'^DCAU', {'btas', 'tnba', 'beyond', 'jl', 'jlu', 'stas'}),
    (r'^TheZetaProject', {'beyond'}),
    (r'^StaticShock', {'btas', 'tnba', 'beyond', 'jl', 'jlu', 'stas'}),
]
PAGE_EXCLUDE = re.compile(
    r'(GodsAndMonsters|2016|2019|1997|AmazingFriends|JusticeLeagueAction|'
    r'TheBatmanSaga|TheBatman2022|Joker2019|BlueBeetle|CatwomanSelinaKyle|'
    r'BeastsOfNoNation|Barbie|RoseAndThorn|BatmanCharacter|NewAnimatedSeries|'
    r'JusticeLeagueOfAmerica|CrisisOnTwoEarths|JusticeLeagueDark)', re.I)

# Dedicated single-character DCAU pages (alphabetical trope sections, no
# per-character folders — the whole page IS one character). The flagship
# folders on the shared pages are "See here" link-out stubs to these.
PAGE_LEVEL_MAP = {
    'DCAUBatman': 'batman-bruce-wayne',
    'DCAUJoker': 'joker',
    'DCAULexLuthor': 'lex-luthor',
    'DCAUSuperman': 'superman-clark-kent',
}

# The FOLDER_RE label group is lazy-but-growable: when the element after the
# "open/close all folders" toggle isn't a folder div, the group swallows the
# toggle AND the next real label ("open/close all folders Catwoman"), and the
# first folder's own label never parses. Strip the toggle div before parsing
# so first folders pair correctly (verified: BTAS Rogues Part1 Catwoman).
TOGGLE_RE = re.compile(
    r'<div class="folderlabel"[^>]*>\s*open/close all folders[\s\S]{0,80}?</div>\s*',
    re.I)


def norm2(s):
    """Stop-word-preserving normalize: tg.norm() eats the single-letter words
    of dotted acronyms ("A.M.A.Z.O." -> "mzo"), so exact matching also runs
    through this variant ("amazo")."""
    return re.sub(r'[^a-z0-9]', '', s.lower())


def norm_page(p):
    """Normalize a stored source / cache stem to a bare TVTropes page name."""
    p = p.split('pmwiki.php/')[-1]
    p = p.split('/')[-1]
    return p[11:] if p.startswith('Characters_') else p


def page_shows(page):
    for pat, shows in PAGE_SHOWS:
        if re.match(pat, page):
            return shows
    return None


def log(line):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {line}\n")
    print(f"[universe-clean] {line}", flush=True)


def load_shows():
    if SHOWS_FILE.exists():
        return json.loads(SHOWS_FILE.read_text())
    chars, page = [], 1
    while True:
        d = json.loads(urllib.request.urlopen(
            f"http://localhost:3000/api/characters?page={page}&pageSize=120").read())
        chars.extend(d["characters"])
        if len(chars) >= d["total"]:
            break
        page += 1
    shows = {c["slug"]: [s["show"] for s in c.get("shows", [])] for c in chars}
    SHOWS_FILE.write_text(json.dumps(shows))
    return shows


def main():
    dry = '--dry' in sys.argv
    tropes = json.loads(OUT.read_text())
    vault = tg.load_vault()
    db_slugs = set(vault.keys())
    vshows = load_shows()
    log(f"tropes.json: {len(tropes)} keys | vault: {len(db_slugs)} chars"
        f"{' | DRY RUN' if dry else ''}")

    # ---- 1. valid folders (toggle-stripped) + page-level DCAU sources ----
    valid_folders = []
    page_level = {}  # slug -> merged tropes from a dedicated page
    for p in sorted((ROOT / 'scraper/raw/tvtropes').glob('*.html')):
        if p.stat().st_size < 15000:
            continue
        text = p.read_text(encoding='utf-8', errors='ignore')
        if '<!--404-->' in text[:200]:
            continue
        stem = norm_page(p.stem)
        if PAGE_EXCLUDE.search(stem) or page_shows(stem) is None:
            continue
        if stem in PAGE_LEVEL_MAP:
            slug = PAGE_LEVEL_MAP[stem]
            if slug in db_slugs:
                merged = []
                for f in tg.parse_page(p.stem, text):
                    for t in f['tropes']:
                        if t not in merged:
                            merged.append(t)
                if merged:
                    page_level[slug] = (merged, tg.BASE + stem)
            continue
        text = TOGGLE_RE.sub(' ', text, count=1)
        for f in tg.parse_page(p.stem, text):
            f['shows'] = page_shows(stem) or set()
            valid_folders.append(f)
    log(f"valid folders: {len(valid_folders)} "
        f"({len({f['page'] for f in valid_folders})} pages) | "
        f"page-level DCAU sources: {len(page_level)}")

    # vault name-part frequency: a part shared by 2+ characters ("Green
    # Lantern", "Superman") is generic — a folder matching ONLY through a
    # generic part describes some other bearer of the title (Jessica Cruz's
    # folder must not hand its tropes to Kai-Ro via "Green Lantern").
    part_count = {}
    raw_parts = {}  # slug -> {norm2(raw part): raw part}
    for slug in db_slugs:
        raw_parts[slug] = {}
        for part in vault[slug]['parts']:
            n2 = norm2(part)
            if len(n2) >= 3:
                raw_parts[slug][n2] = part
        for part in vault[slug]['names']:
            part_count[part] = part_count.get(part, 0) + 1

    # ---- 2. classify ----
    ok, bad = {}, {}
    for key, entry in list(tropes.items()):
        if key not in db_slugs:
            continue
        src = norm_page(entry.get('source') or '')
        ps = page_shows(src)
        vs = set(vshows.get(key) or [])
        if PAGE_EXCLUDE.search(src):
            bad[key] = f"excluded page {src}"
        elif ps is None:
            bad[key] = f"unmapped page {src}"
        elif not vs:
            ok[key] = src  # franchise import, no shows to verify against
        elif vs & ps:
            ok[key] = src
        else:
            bad[key] = f"universe {sorted(ps)} disjoint {sorted(vs)} ({src})"
    log(f"classified: {len(ok)} ok, {len(bad)} bad")

    # ---- 3. strict re-match with contention resolution ----
    bad_set = set(bad)
    candidates = {}  # slug -> list of (score, tropes_count, folder|None, why)
    # dedicated DCAU pages outrank everything
    for slug, (merged, src) in page_level.items():
        if slug in bad_set:
            candidates[slug] = [(300, len(merged), None, f'page-level {src}')]
            continue
    valid_folders = [f for f in valid_folders
                     if PAGE_LEVEL_MAP.get(norm_page(f['page'])) is None]
    for f in valid_folders:
        fs = f['shows']
        # manual-map hits for this folder's label
        manual_hits = [(slug, pat) for pat, slug in tg.MANUAL_MAP
                       if re.match(pat, f['label'], re.I) and slug in bad_set]
        folder_cands = {}
        for slug in bad_set:
            vs = set(vshows.get(slug) or [])
            if vs and not (vs & fs):
                continue
            score, why = 0, None
            for mslug, pat in manual_hits:
                if mslug == slug:
                    score, why = 200, f'manual {pat}'
                    break
            if not score:
                # slug part index: each raw part contributes a tg-norm key
                # and a norm2 key, both pointing at the same scoring part
                # (a folder name must match THE SAME part it scores against
                # — "Green Lantern" hits the generic "greenlantern" part,
                # never the specific "kairo" part of the same character)
                part_idx = []
                for raw in vault[slug]['parts']:
                    pn, pn2 = tg.norm(raw), norm2(raw)
                    cnt = part_count.get(pn, 1) if pn else 1
                    if len(pn) >= 3:
                        part_idx.append((pn, pn, cnt))
                    if len(pn2) >= 3 and pn2 != pn:
                        part_idx.append((pn2, pn, cnt))
                # candidate names: rich-extracted names + the label itself
                # (dotted-acronym labels like "A.M.A.Z.O." never survive
                # split_names' short-token filter, but norm2(label) matches)
                for name in list(f['names']) + [f['label']]:
                    nn, n2 = tg.norm(name), norm2(name)
                    if len(nn) < 3 and len(n2) < 3:
                        continue
                    for key, part, cnt in part_idx:
                        if nn == key or n2 == key:
                            # specific part (unique bearer) beats generic
                            # title parts ("Green Lantern", "Superman")
                            base = 150 if cnt == 1 else 100
                            s = base + len(part)
                            if s > score:
                                score, why = s, f'exact "{name}"'
                    # suffix tier: a multi-word folder name that a vault part
                    # ends with ("Barbara Gordon" ⊂ "Commissioner Barbara
                    # Gordon") — titles are commonly prefixed in vault names.
                    # Word-aligned so "Joker" never matches "Jokerz".
                    if len(name.split()) >= 2:
                        for raw in vault[slug]['parts']:
                            if raw.lower().endswith(' ' + name.lower()):
                                s = 140 + len(norm2(name))
                                if s > score:
                                    score, why = s, f'suffix "{name}" ⊂ "{raw}"'
            if score:
                if vs and vshows[slug][0] in fs:
                    score += 30  # primary-show bonus
                folder_cands[slug] = (score, why)
        if not folder_cands:
            continue
        # a folder awards ONLY its best slug (strict margin, else ambiguous)
        ranked = sorted(folder_cands.items(), key=lambda kv: -kv[1][0])
        if len(ranked) > 1 and ranked[0][1][0] == ranked[1][1][0]:
            continue  # ambiguous — the folder can't decide
        slug, (score, why) = ranked[0]
        candidates.setdefault(slug, []).append(
            (score, len(f['tropes']), f, why))

    replaced, dropped = {}, []
    for slug in sorted(bad):
        cands = candidates.get(slug)
        if cands:
            cands.sort(key=lambda c: (-c[0], -c[1]))
            score, _, f, why = cands[0]
            if f is None:  # page-level dedicated DCAU page
                tropes_, src = page_level[slug]
                replaced[slug] = {'name': slug, 'source': src,
                                  'tropes': tropes_}
                log(f"  REPLACE {slug}: {len(tropes_)} tropes from dedicated "
                    f"page {src.split('/')[-1]} [was: {bad[slug]}]")
                continue
            replaced[slug] = {'name': f['label'],
                              'source': tg.BASE + norm_page(f['page']),
                              'tropes': f['tropes']}
            log(f"  REPLACE {slug}: {len(f['tropes'])} tropes from "
                f"{f['label']!r} @ {norm_page(f['page'])} ({why}) "
                f"[was: {bad[slug]}]")
        else:
            dropped.append(slug)
            log(f"  DROP    {slug} [was: {bad[slug]}]")

    if dry:
        log(f"DRY: would replace {len(replaced)}, drop {len(dropped)}, "
            f"purge bcc-* {sum(1 for k in tropes if k.startswith('bcc-'))}")
        return

    # ---- 4. apply ----
    for slug in dropped:
        del tropes[slug]
    for slug, entry in replaced.items():
        tropes[slug] = entry
    bcc = [k for k in list(tropes) if k.startswith('bcc-')]
    for k in bcc:
        del tropes[k]
    tmp = OUT.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(tropes, indent=1))
    tmp.replace(OUT)
    log(f"wrote {OUT}: -{len(dropped)} dropped, {len(replaced)} replaced, "
        f"-{len(bcc)} bcc purged; DB-attached now "
        f"{sum(1 for k in tropes if k in db_slugs)}")

    # ---- 5. sync ----
    try:
        req = urllib.request.Request(
            'http://localhost:3000/api/admin/pipeline',
            method='POST', data=b'{"job":"sync"}',
            headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=90) as r:
            log(f"sync POST -> HTTP {r.status}")
    except Exception as e:
        log(f"sync POST failed: {e} — run sync manually")
    log('[universe-clean] DONE')


if __name__ == '__main__':
    main()
