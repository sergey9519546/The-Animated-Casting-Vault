#!/usr/bin/env python3
"""
tropes-gap.py — close the character-tropes coverage gap, end to end.

The vault has 1,912 characters; only ~520 carry tropes. This scraper:

  PHASE 0  remap tropes.json entries whose keys don't match DB slugs
           (slug drift from the old tropes.ts matcher: 'aquagirl-marina'
           vs DB 'aquagirl', 'venom' vs 'venom-eddie-brock', ...) —
           recovers ~50 already-scraped entries lost to key mismatch.
  PHASE 1  re-parse every cached TVTropes page with RICH name extraction:
           folder labels, h3 headers, header parentheticals ("Terrific Trio
           (Mike Morgan, Mary Michaels, Stuart Lowe)"), and Voiced-by
           parentheticals ("Robert Davi (Magma)").
  PHASE 2  strict-match the no-trope DB characters against folder names —
           exact normalized equality first, page-context disambiguation for
           name collisions (4 Green Lanterns!), ratio >= 0.92 fallback.
           Manual alias map for label quirks ("Batman II" = Terry McGinnis).
  PHASE 3  discovery crawl for the still-unmatched: walk links from ALL
           cached pages (the old scraper only discovered from index pages),
           fetch uncached pages within the vault universe, parse, match —
           until quiescent.
  PHASE 4  merge (never overwrite existing good entries), backup, write
           tropes.json, POST the pipeline sync.

Run:  python3 scraper/tropes-gap.py              # all phases
      python3 scraper/tropes-gap.py --offline    # PHASE 0/1/2/4 only (cached pages, no crawl)
                                           # — use while tvtropes.org sits behind its
                                           # Cloudflare wall (403 on api.php + pages)
Log:  scraper/logs/tropes-gap.log
"""
import json
import os
import re
import sqlite3
import sys
import time
import html as htmllib
import random
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path('/home/z/my-project')
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes'
OUT = ROOT / 'scraper' / 'data' / 'tropes.json'
MERGED = ROOT / 'scraper' / 'data' / 'characters-merged.json'
DB = ROOT / 'db' / 'custom.db'
LOG = ROOT / 'scraper' / 'logs' / 'tropes-gap.log'
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/'

os.makedirs(LOG.parent, exist_ok=True)


def log(msg):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {msg}\n")
    print(f"[tropes-gap {time.strftime('%H:%M:%S')}] {msg}", flush=True)


# ---------------------------------------------------------------- parsing

FOLDER_RE = re.compile(
    r'<div class="folderlabel"[^>]*>([\s\S]*?)</div>\s*(?:<p>\s*)?<div[^>]*class="folder[" ][^>]*>([\s\S]*?)(?=<div class="folderlabel"|<div class="pagecontent end">|$)',
    re.I,
)
TROPE_RE = re.compile(r"/pmwiki/pmwiki\.php/(?:Main|UsefulNotes|Trivia|Analysis)/([A-Za-z0-9]+)")
LINK_RE = re.compile(r"/pmwiki/pmwiki\.php/Characters/([A-Za-z0-9]+)")
VA_PAREN_RE = re.compile(r"<strong>Voiced by</strong>[^<]*(?:<[^>]+>)*[\s\S]{0,600}?(?=</div>|<p>|Appearances)")
H3_RE = re.compile(r'<h[23][^>]*>([\s\S]{0,200}?)</h[23]>')

# structural folder labels — alphabetical index sections, controls, meta
STRUCTURAL = re.compile(
    r'^(open/close|tropes?\b|examples?\b|main characters\b|characters\b|'
    r'[a-z](-\s?[a-z])?$|[a-z] to [a-z]|#|a-c|d-g|t|u|v|w|x|y|z|'
    r'spoilers|others|misc|allies|villains|heroes|supporting cast)$',
    re.I,
)
META_PAREN = re.compile(r'spoiler|unmarked|death|deceased|fake|real name|voiced|aka', re.I)


def strip_tags(s):
    return re.sub(r'<[^>]+>', ' ', s)


def clean(s):
    s = htmllib.unescape(s).replace('\xa0', ' ')
    s = strip_tags(s)
    return re.sub(r'\s+', ' ', s).strip()


def norm(s):
    s = s.lower()
    s = re.sub(r'\b(the|a|an)\b', ' ', s)
    s = re.sub(r'[^a-z0-9]', '', s)
    return s


def split_names(label):
    """Split a folder label / header into candidate character names."""
    label = clean(label)
    names = set()
    # whole label, minus meta parentheticals ("The Joker (UNMARKED SPOILERS)"
    # must not become a candidate for a character named "Spoiler")
    bare = re.sub(r'\s*\([^()]*\b(?:spoilers?|unmarked)\b[^()]*\)', '', label, flags=re.I).strip()
    if bare:
        names.add(bare)
    # parts around / and , and parens content
    for part in re.split(r'[/,]', label):
        part = part.strip()
        if len(part) >= 3:
            names.add(part)
    for paren in re.findall(r'\(([^)]{3,120})\)', label):
        if META_PAREN.search(paren):
            continue
        for part in re.split(r',|\band\b', paren):
            part = part.strip()
            if len(part) >= 3:
                names.add(part)
    return {n for n in names if len(norm(n)) >= 3 and not STRUCTURAL.match(n)}


def parse_page(page, html_text):
    """Parse a Characters page → list of {names, tropes, page}."""
    body = re.sub(r'<script[\s\S]*?</script>', ' ', html_text)
    body = re.sub(r'<!--[\s\S]*?-->', ' ', body)
    folders = []
    for m in FOLDER_RE.finditer(body):
        label_html, content = m.group(1), m.group(2)
        label = clean(label_html)
        # folder chrome: "open/close all folders Batman II" -> "Batman II"
        label = re.sub(r'^open/close all folders\s*', '', label, flags=re.I).strip()
        if not label or STRUCTURAL.match(label):
            continue
        # trope links in folder content
        tropes, seen = [], set()
        for tm in TROPE_RE.finditer(content):
            t = tm.group(1)
            if t.lower() in ('tropes', 'tropeindex', 'homepage'):
                continue
            if t not in seen:
                seen.add(t)
                tropes.append(t)
            if len(tropes) >= 60:
                break
        if not tropes:
            continue
        # rich name set: label + h3 headers inside + VA parens
        names = split_names(label)
        for h3 in H3_RE.finditer(content[:4000]):
            names |= split_names(h3.group(1))
        for va in VA_PAREN_RE.finditer(content[:4000]):
            for paren in re.findall(r'\(([^)]{2,60})\)', va.group(0)):
                p = clean(paren)
                if len(p) >= 3 and not META_PAREN.search(p):
                    names.add(p)
        folders.append({'names': sorted(names), 'label': label,
                        'tropes': tropes, 'page': page})
    return folders


# ---------------------------------------------------------------- vault

PAGE_SHOWS = [
    # show keys as stored in Character.shows; films count as their series
    (r'^(TheNewBatmanAdventures|BatmanTheAnimatedSeries)', {'btas', 'tnba', 'subzero', 'motp', 'motb'}),
    (r'^BatmanBeyondJusticeLeagueUnlimited', {'jlu', 'beyond', 'rotj'}),
    (r'^BatmanBeyond', {'beyond', 'rotj'}),
    (r'^SupermanTheAnimatedSeries', {'stas', 'brainiac'}),
    (r'^SpiderManTheAnimatedSeries', {'spiderman'}),
    # X-Men TAS character pages: the vault's X-Men members are the
    # Spider-Man (1994) crossover versions (Secret Wars / Spider Wars arcs)
    (r'^XMenTheAnimatedSeries', {'spiderman'}),
    (r'^JusticeLeagueUnlimited', {'jlu'}),
    (r'^JusticeLeague', {'jl', 'jlu'}),
    (r'^TheBatman2004', {'batman2004', 'bvd'}),
    (r'^DCAU', {'btas', 'tnba', 'subzero', 'motp', 'motb', 'beyond', 'rotj',
                'jl', 'jlu', 'stas', 'brainiac'}),
]

# label quirks the fuzzy matcher can't resolve — label regex -> DB slug
MANUAL_MAP = [
    (r'^Batman II$', 'batman-terry-mcginnis'),
    (r'^Green Lantern$', 'green-lantern-john-stewart'),   # JL/JLU/DCAU context
    (r'^Batman$', 'batman-bruce-wayne'),
    (r'^Superman$', 'superman'),
    # 2026-11-19 audit: near-miss labels the strict matcher rejected
    (r'^Curar\u00e9$', 'curare'),            # accent: label Curar\u00e9, vault Curare
    (r'^Candice$', 'candace'),              # spelling variant (Thorne's aide, BTAS)
    (r'^Iron Spider-Man$', 'armored-spider-man'),  # label vs vault name variant
    (r'^Professor X$', 'professor-charles-xavier'),  # X-Men TAS folder label
    # 2026-11-19 universe-clean audit: spelling variants on cached pages
    (r'^Leslie Tompkins$', 'dr-leslie-thompkins'),   # TVTropes misspelling (no h)
    (r'^Mister Mxyzptlk$', 'mr-mxyzptlk'),           # Mister vs Mr.
]


def page_shows(page):
    for pat, shows in PAGE_SHOWS:
        if re.match(pat, page):
            return shows
    return set()


# Cache pages that belong to the vault's universe (the eight shows). Page
# stems, with any "Characters_" cache prefix already stripped.
_IN = (
    r'BatmanBeyond(MainCharacters|RecurringCharacters|Villains|OneShotVillains'
    r'|JusticeLeagueUnlimited)?',
    r'BatmanTheAnimatedSeries(Allies|Minions|OtherVillains|BatmanAndBatFamily'
    r'|BatmanAndBatfamily|RoguesGalleryPart[1-4](Minions)?)?',
    r'DCAnimatedUniverse',
    r'DCAU(Batman|Joker|LexLuthor|Superman|JusticeLeagueAllies|JusticeLeagueTheLeague)',
    r'JusticeLeague(Allies|Cadmus|FoundingMembers|OtherVillains|SecretSociety|TheLeague)?',
    r'SpiderManTheAnimatedSeries(MainCharacters|AlternateSpiderMen|OtherHeroes'
    r'|SupportingCast|Villains)?',
    r'SupermanTheAnimatedSeries(MainCharacters|AlienAntagonists|Allies'
    r'|Apokolips|EarthAntagonists)?',
    r'TheBatman2004(Antagonists|OneShotBatmanEnemies|Protagonists|RecurringEnemies)?',
    r'TheNewBatmanAdventures',
    r'XMenTheAnimatedSeries(XMen)?',
)
IN_UNIVERSE = re.compile('^(?:' + '|'.join(_IN) + r')$')


def load_vault():
    """DB slug -> {name parts, aliases, shows}; merged for shows."""
    db = sqlite3.connect(DB)
    chars = {}
    for slug, name, aliases in db.execute('SELECT slug, name, aliases FROM Character'):
        parts = [p.strip() for p in re.split(r'[/,]', name) if p.strip()]
        try:
            for a in json.loads(aliases or '[]'):
                for p in re.split(r'[/,]', a):
                    p = p.strip()
                    if p:
                        parts.append(p)
        except Exception:
            pass
        chars[slug] = {'parts': parts, 'names': {norm(p) for p in parts if norm(p)}}
    db.close()
    merged = json.load(open(MERGED))
    # shows come from the DB column (the source of truth). The old lookups
    # via a slugified characters-merged.json misaligned shows to the wrong
    # characters (Bonk -> jlu only, Blade -> beyond) and made every
    # page-context check wrong. 2026-12-12 offline audit.
    db = sqlite3.connect(DB)
    for slug in chars:
        chars[slug]['shows'] = set()
    for slug, shows_json in db.execute(
            "SELECT slug, shows FROM Character WHERE shows NOT IN ('', '[]')"):
        try:
            chars[slug]['shows'] = {
                e.get('show') for e in json.loads(shows_json) if e.get('show')}
        except Exception:
            pass
    db.close()
    aligned = sum(1 for slug in chars if chars[slug]['shows'])
    log(f"vault shows known for {aligned} of {len(chars)} DB slugs")
    return chars


def context_ok(slug, page_shows_set, vault):
    """A vault character may only take tropes from a page of a show it
    appears in (shows from Character.shows; empty = unknown = allow).
    Stops cross-show hits like The Batman 2004's Clayface (Ethan Bennet)
    absorbing BTAS Clayface's folder."""
    have = vault[slug].get('shows') or set()
    return (not page_shows_set) or (not have) or bool(have & page_shows_set)


# the DC animated continuity (series + films); The Batman 2004 and
# Spider-Man TAS are separate continuities
DC_CONTINUITY = {'btas', 'tnba', 'beyond', 'rotj', 'subzero', 'motp', 'motb',
                 'jl', 'jlu', 'stas', 'brainiac'}


def distinctive_ok(slug, nn, fs, vault):
    """Cross-show allowance inside the DC animated continuity: an exact
    WHOLE canonical name of >= 7 normalized chars (Brainiac 5, Bouncing Boy,
    Virman Vundabar, Mantis — JLU guest chars whose folders sit on STAS
    pages) may cross shows. Short names (Boss, Jake, Blade, Shark, Robin) and
    part/alias names (Clayface of "Clayface / Ethan Bennet") never do."""
    parts = vault[slug]['parts']
    if not parts or norm(parts[0]) != nn or len(nn) < 7:
        return False
    have = vault[slug].get('shows') or set()
    return bool(have & DC_CONTINUITY) and bool(fs & DC_CONTINUITY)


# collective entries ("Ra's al Ghul's Henchmen", "Barbara Gordon's Friends",
# "Thugs (The Mechanic)") must not absorb an individual's folder
GROUP_RE = re.compile(
    r'\b(henchmen|henchman|henchwoman|goons?|thugs?|minions?|guards?|gang|crew|'
    r'friends?|workers?|officers?|family|brothers?|sisters?|team|duo|trio|quartet|'
    r'robbers?|criminals?|terrorists?|nurses?|reporters?|cops?|soldiers?|'
    r'scientists?|doctors?|men|women|boys?|girls?)\b', re.I)


def group_ok(slug, folder, vault):
    """Reject when the vault entry is a collective but the folder is one
    individual (Ra's al Ghul's Henchmen <- "Ra's al Ghul", 60 tropes)."""
    parts = vault[slug]['parts']
    primary = parts[0] if parts else ''
    if GROUP_RE.search(primary) and not GROUP_RE.search(folder['label']):
        return False
    return True


def match_folder(folder, vault, need_slugs):
    """Match a parsed folder to at most a few vault slugs. Returns [(slug, why)]."""
    hits = []
    fs = page_shows(folder['page'])
    need_slugs = [s for s in need_slugs if group_ok(s, folder, vault)]
    for name in folder['names']:
        nn = norm(name)
        if len(nn) < 3:
            continue
        # exact normalized hit
        cands = [s for s in need_slugs if nn in vault[s]['names']
                 and (context_ok(s, fs, vault) or distinctive_ok(s, nn, fs, vault))]
        if cands:
            if len(cands) > 1:
                # disambiguate by page-show context
                ctx = [s for s in cands if vault[s]['shows'] & fs]
                cands = ctx or []
            for s in cands[:3]:
                hits.append((s, f'exact "{name}"'))
            continue
        # near match
        best, best_score = None, 0.0
        for s in need_slugs:
            if not (context_ok(s, fs, vault) or distinctive_ok(s, nn, fs, vault)):
                continue
            for vn in vault[s]['names']:
                if len(vn) < 4 or len(nn) < 4:
                    continue
                if nn == vn:
                    best, best_score = s, 1.0
                    break
                # 2026-12-12 offline audit: the old substring shortcut
                # (nn in vn or vn in nn -> 0.93) mis-linked compound labels
                # onto generic extras ("Spoiler" <- "UNMARKED SPOILERS",
                # "Barbara Gordon's Friends" <- "Batgirl Returns"). Ratio only.
                score = SequenceMatcher(None, nn, vn).ratio()
                if score > best_score:
                    best, best_score = s, score
            if best_score == 1.0:
                break
        if best and best_score >= 0.92:
            hits.append((best, f'fuzzy {best_score:.2f} "{name}"'))
    # manual map (label-level)
    for pat, slug in MANUAL_MAP:
        if re.match(pat, folder['label'], re.I):
            if slug in need_slugs:
                # context check for GL: JL/DCAU pages only
                if slug == 'green-lantern-john-stewart' and not (fs & {'jl', 'jlu', 'btas', 'tnba', 'beyond', 'stas'}):
                    continue
                hits.append((slug, f'manual {pat}'))
    # dedupe, keep order
    out, seen = [], set()
    for s, why in hits:
        if s not in seen:
            seen.add(s)
            out.append((s, why))
    return out[:4]


# ---------------------------------------------------------------- phases

def phase0_remap(tropes, db_slugs, vault):
    """Re-key tropes.json entries whose slug drifted from the DB.

    Collects ALL candidates >= 0.95, then disambiguates by full-name
    similarity and canonical-name specificity ("Commissioner Gordon" ->
    commissioner-james-gordon, not the minor character "Gordon")."""
    fixed = {}
    for key, entry in tropes.items():
        if key in db_slugs or key.startswith('bcc-'):
            fixed[key] = entry
            continue
        name = entry.get('name', '')
        full_nn = norm(name)
        cands = {}
        for part in re.split(r'[/,]', name):
            pn = norm(part)
            if len(pn) < 4:
                continue
            for slug in db_slugs:
                if pn in vault[slug]['names']:
                    cands[slug] = max(cands.get(slug, 0), 1.0)
                    continue
                sc = 0.0
                for vn in vault[slug]['names']:
                    if len(pn) >= 6 and len(vn) >= 6 and (pn in vn or vn in pn):
                        sc = max(sc, 0.95)
                    else:
                        sc = max(sc, SequenceMatcher(None, pn, vn).ratio())
                if sc >= 0.95:
                    cands[slug] = max(cands.get(slug, 0), sc)
        if cands:
            def rank(s):
                cn = norm(vault[s]['parts'][0]) if vault[s]['parts'] else ''
                full_sim = SequenceMatcher(None, full_nn, cn).ratio()
                return (cands[s], full_sim, len(cn))
            best = max(cands, key=rank)
            if best not in fixed or len(entry.get('tropes', [])) > len(fixed[best].get('tropes', [])):
                log(f"  remap {key} -> {best} (score {cands[best]:.2f})")
                fixed[best] = entry
                continue
        fixed[key] = entry  # keep as-is; bcc / out-of-vault reference
    return fixed


def main():
    tropes = json.load(open(OUT))
    vault = load_vault()
    db_slugs = set(vault.keys())

    db = sqlite3.connect(DB)
    have = {s for (s,) in db.execute(
        'SELECT slug FROM Character WHERE tropeSource IS NOT NULL')}
    db.close()
    need = [s for s in db_slugs if s not in have]
    log(f"vault {len(db_slugs)} chars | with tropes {len(have)} | gap {len(need)}")

    # ---- PHASE 0: remap drifted keys
    before = sum(1 for k in tropes if k in db_slugs)
    tropes = phase0_remap(tropes, db_slugs, vault)
    after = sum(1 for k in tropes if k in db_slugs)
    log(f"PHASE 0 remap: DB-attached entries {before} -> {after}")

    # ---- PHASE 1: parse cache — in-universe pages only (both cache naming
    # schemes; the "Characters_" prefix is stripped and duplicates skipped).
    # The cache also holds out-of-universe pages crawled as context (Barbie,
    # The Batman 2022, Justice League Action, comics JLA, Caped Crusader...)
    # and they produced the worst cross-universe mis-links in the
    # 2026-12-12 offline audit, so they are ignored here.
    folders, parsed, skipped = [], set(), set()
    for p in sorted(RAW.glob('*.html')):
        if p.stat().st_size < 15000:
            continue
        text = p.read_text(encoding='utf-8', errors='ignore')
        if '<!--404-->' in text[:200]:
            continue
        page = p.stem[10:] if p.stem.startswith('Characters_') else p.stem
        if not IN_UNIVERSE.match(page):
            skipped.add(page)
            continue
        if page in parsed:
            continue
        parsed.add(page)
        folders.extend(parse_page(page, text))
    log(f"PHASE 1 cache: {len(folders)} folders from {len(parsed)} in-universe pages; "
        f"{len(skipped)} out-of-universe pages ignored")

    # ---- PHASE 2: match
    def run_match(need_slugs, folders):
        found = {}
        for f in folders:
            for slug, why in match_folder(f, vault, need_slugs):
                if slug not in found or len(f['tropes']) > len(found[slug]['tropes']):
                    found[slug] = {'name': f['label'], 'source': BASE + f['page'],
                                   'tropes': f['tropes']}
                    if why.startswith(('fuzzy', 'manual')):
                        log(f"  {slug} <- \"{f['label']}\" [{f['page']}] "
                            f"{why} ({len(f['tropes'])} tropes)")
        return found

    found = run_match(set(need), folders)
    log(f"PHASE 2 cache-match: {len(found)} of {len(need)} gap chars recovered")

    # ---- PHASE 3: discovery crawl for the rest
    still = [s for s in need if s not in found]
    if '--offline' in sys.argv:
        log(f"PHASE 3 skipped (--offline): {len(still)} chars still unmatched; "
            f"no network crawl while the Cloudflare wall is up")
    elif still:
        log(f"PHASE 3: {len(still)} chars unmatched — crawling new pages")
        import cloudscraper  # lazy: not installed/needed for an offline run
        session = cloudscraper.create_scraper(
            browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})

        def fetch(name):
            cp = RAW / (re.sub(r'[^A-Za-z0-9]', '_', name) + '.html')
            if cp.exists() and (cp.stat().st_size > 15000 or
                                cp.read_text(encoding='utf-8', errors='ignore').startswith('<!--404-->')):
                return None if cp.stat().st_size < 15000 else cp.read_text(encoding='utf-8', errors='ignore')
            url = BASE + name
            for i in range(4):
                try:
                    r = session.get(url, timeout=45)
                    if r.status_code == 200 and len(r.text) > 15000:
                        cp.write_text(r.text, encoding='utf-8')
                        return r.text
                    if r.status_code == 404:
                        cp.write_text('<!--404-->', encoding='utf-8')
                        return None
                    log(f"  http {r.status_code} {name} (try {i+1})")
                except Exception as e:
                    log(f"  err {name}: {str(e)[:80]} (try {i+1})")
                time.sleep(1.5 + 2 * i)
            return None

        # discover from ALL cached pages this time (not just indexes)
        allowed = (
            'BatmanTheAnimatedSeries', 'TheNewBatmanAdventures', 'BatmanBeyond',
            'SupermanTheAnimatedSeries', 'SpiderManTheAnimatedSeries', 'JusticeLeague',
            'TheBatman', 'DCAU', 'BatmanMysteryOfTheBatwoman', 'BatmanMaskOfThePhantasm',
            'BatmanSubZero', 'BatmanMysteryOfTheBatwoman', 'WorldsFinest',
            # 2026-11-19: the Spider-Man OtherHeroes page links here for the
            # X-Men members (Wolverine, Jean Grey, Rogue, Gambit, Beast,
            # Professor X, Jubilee) — vault chars via the crossovers
            'XMenTheAnimatedSeries',
        )
        queue = set()
        for p in RAW.glob('*.html'):
            text = p.read_text(encoding='utf-8', errors='ignore')
            for link in LINK_RE.findall(text):
                if any(link.startswith(a) for a in allowed):
                    queue.add(link)
        # known-good seeds the old crawl missed
        queue |= {
            'TheNewBatmanAdventures', 'JusticeLeagueUnlimited', 'DCAnimatedUniverse',
        }
        queue = {q for q in queue if not q.startswith('TheBatman2022')}
        log(f"  discovery queue: {len(queue)} candidate pages")

        new_folders = []
        fetched = 0
        for name in sorted(queue):
            cp = RAW / (re.sub(r'[^A-Za-z0-9]', '_', name) + '.html')
            if cp.exists() and (cp.stat().st_size > 15000 or
                                cp.read_text(encoding='utf-8', errors='ignore').startswith('<!--404-->')):
                continue  # already parsed in phase 1
            html_text = fetch(name)
            fetched += 1
            if html_text:
                pf = parse_page(name, html_text)
                new_folders.extend(pf)
                # expand discovery from this page too
                for link in LINK_RE.findall(html_text):
                    if any(link.startswith(a) for a in allowed):
                        cp2 = RAW / (re.sub(r'[^A-Za-z0-9]', '_', link) + '.html')
                        if not cp2.exists() and link not in queue:
                            queue.add(link)
            if fetched % 25 == 0:
                log(f"  fetched {fetched} new pages, queue {len(queue) - fetched} left")
            time.sleep(1.2 + random.random() * 0.8)
        log(f"  crawl done: {fetched} new pages fetched, {len(new_folders)} new folders")

        found2 = run_match(set(still), new_folders)
        log(f"PHASE 3 crawl-match: +{len(found2)} more chars")
        found.update(found2)
        still = [s for s in need if s not in found]

    # ---- PHASE 4: merge + write
    for slug, entry in found.items():
        if slug not in tropes or not tropes[slug].get('tropes'):
            tropes[slug] = entry
    backup = str(OUT) + '.bak-gap'
    os.replace(OUT, backup)
    with open(OUT, 'w') as f:
        json.dump(tropes, f, indent=1)
    total_db = sum(1 for k in tropes if k in db_slugs)
    log(f"PHASE 4: wrote {OUT} — {total_db} DB-attached entries "
        f"(was {before}); unmatched remainder: {len(still)}")
    if still:
        log(f"  remainder sample: {[vault[s]['parts'][0] for s in still[:20]]}")

    # trigger sync so the DB absorbs the new tropes
    try:
        import urllib.request
        req = urllib.request.Request('http://localhost:3000/api/admin/pipeline',
                                     method='POST', data=b'{"job":"sync"}',
                                     headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=90) as r:
            log(f"sync POST -> HTTP {r.status}")
    except Exception as e:
        log(f"sync POST failed: {e} — run sync manually")

    log('[tropes-gap] DONE')


if __name__ == '__main__':
    main()
